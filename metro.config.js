const { mergeConfig } = require('@react-native/metro-config')
const { getDefaultConfig } = require('expo/metro-config')
const path = require('path')

const emptyShim = path.resolve(__dirname, 'shims', 'empty.js')
const e2eStubs =
  process.env.HOLOGRAM_E2E === '1'
    ? {
        'react-native-vision-camera-barcode-scanner': path.resolve(__dirname, 'shims', 'e2e', 'barcode-scanner.js'),
        'react-native-vision-camera-ocr-plus': path.resolve(__dirname, 'shims', 'e2e', 'ocr-plus.js'),
      }
    : {}
/**
 * Metro configuration
 * https://reactnative.dev/docs/metro
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
const config = {
  transformer: {
    getTransformOptions: async () => ({
      transform: {
        experimentalImportSupport: false,
        inlineRequires: true,
      },
    }),
  },
  resolver: {
    // Ensure Metro prefers browser-compatible entrypoints where available.
    // This prevents Node-only modules (eg `require('https')`) from being pulled
    // into the React Native bundle when a package provides a `browser` mapping.
    // Note: we prefer `main` over `module` because some packages publish an
    // incorrect `module` path (eg missing dist ESM builds), which Metro treats
    // as the "main module field".
    resolverMainFields: ['react-native', 'browser', 'main', 'module'],
    sourceExts: ['jsx', 'js', 'ts', 'tsx', 'cjs', 'mjs', 'json'],
    extraNodeModules: {
      stream: require.resolve('readable-stream'),
      crypto: require.resolve('isomorphic-webcrypto'),
      https: emptyShim,
      http: emptyShim,
      url: emptyShim,
      util: emptyShim,
    },
  },
}

const merged = mergeConfig(getDefaultConfig(__dirname), config)

// Bypass Expo's automatic `react-native-vector-icons` -> `@expo/vector-icons`
// alias, to prevent ExpoAsset native module not found error.
const rnviRoot = path.dirname(require.resolve('react-native-vector-icons/package.json'))
merged.resolver.resolveRequest = (context, moduleName, platform) => {
  // lru-cache (used by Credo caches) loads `node:diagnostics_channel` with a dynamic import.
  // React Native does not have this module. Without an empty module, the import throws when
  // lru-cache loads, and every Credo cache operation fails.
  if (moduleName === 'node:diagnostics_channel' || moduleName === 'diagnostics_channel') {
    return { type: 'empty' }
  }
  if (e2eStubs[moduleName]) {
    return { type: 'sourceFile', filePath: e2eStubs[moduleName] }
  }
  const match = /^react-native-vector-icons(?:\/(.+))?$/.exec(moduleName)
  if (match) {
    const sub = match[1]
    const target = sub ? path.join(rnviRoot, sub) : rnviRoot
    return { type: 'sourceFile', filePath: require.resolve(target) }
  }
  return context.resolveRequest(context, moduleName, platform)
}

module.exports = merged
