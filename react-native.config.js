const withoutIos = { platforms: { ios: null } }

module.exports = {
  project: {
    ios: {
      automaticPodsInstallation: false,
    },
    android: {},
  },
  assets: ['./src/assets/fonts'],
  // The MLKit pods have no arm64 simulator slice
  dependencies:
    process.env.HOLOGRAM_E2E === '1'
      ? {
          'react-native-vision-camera-barcode-scanner': withoutIos,
          'react-native-vision-camera-ocr-plus': withoutIos,
        }
      : {},
}
