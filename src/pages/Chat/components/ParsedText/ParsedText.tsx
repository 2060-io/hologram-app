import { Text } from '@src/components/common'
import { TextProps as CommonTextProps } from '@src/components/common/Text/TextProps'
import { AppTheme } from '@src/styles'
import { logError } from '@src/utils'
import { MarkdownSpan, parseMarkdown } from '@src/utils/markdown'
import React, { useMemo } from 'react'
import { Linking, Text as NativeText, Platform, StyleSheet, TextProps } from 'react-native'

type ParsedTextProps = {
  theme: AppTheme
  text: string
  textProps?: TextProps
}

const ParsedText: React.FC<ParsedTextProps> = ({ theme, text, textProps }) => {
  const styles = getStyles(theme)
  const spans = useMemo(() => parseMarkdown(text ?? ''), [text])

  const onUrlPress = (url: string) => {
    Linking.openURL(url).catch(() => logError('No handler for URL:', url))
  }

  return (
    <Text style={styles.textStyle} {...textProps}>
      {spans.map((span, index) => {
        const { url } = span
        if (isPlain(span)) return span.text
        return (
          <Text
            key={`${index}-${span.text}`}
            fontFamily={getFontFamily(span)}
            style={[
              span.heading && styles.heading,
              span.quote && styles.quote,
              span.strikethrough && styles.strikethrough,
              url && styles.link,
              url && { color: url.startsWith('https') ? theme.colors.green : theme.colors.orange },
            ]}
            onPress={url ? () => onUrlPress(url) : undefined}
          >
            {span.code ? <NativeText style={styles.code}>{span.text}</NativeText> : span.text}
          </Text>
        )
      })}
    </Text>
  )
}

const isPlain = ({ text, ...style }: MarkdownSpan) => Object.keys(style).length === 0

const getFontFamily = ({ bold, italic }: MarkdownSpan): CommonTextProps['fontFamily'] => {
  if (bold && italic) return 'EuclidCircularA-BoldItalic'
  if (bold) return 'EuclidCircularA-Bold'
  if (italic) return 'EuclidCircularA-Italic'
  return 'EuclidCircularA-Regular'
}

const getStyles = (theme: AppTheme) =>
  StyleSheet.create({
    textStyle: {
      color: theme.colors.primaryText,
      fontSize: theme.fontSize.md2,
    },
    heading: {
      fontSize: theme.fontSize.lg,
    },
    quote: {
      opacity: 0.7,
    },
    strikethrough: {
      textDecorationLine: 'line-through',
    },
    code: {
      fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
    },
    link: {
      textDecorationLine: 'underline',
    },
  })

export default ParsedText
