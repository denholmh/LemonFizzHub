import { colors, inlineParts, parseArticle } from '@lemonfizz/shared';
import { Linking, Text, View } from 'react-native';

/** An article's safe formatting, as native text: headings, bullet lists, bold and links. */
export function ArticleBody({ body }: { body: string }) {
  return (
    <View style={{ gap: 12 }}>
      {parseArticle(body).map((block, i) => {
        const key = `${block.type}-${i}`;
        if (block.type === 'heading') {
          return (
            <Text
              key={key}
              accessibilityRole="header"
              style={{
                fontSize: block.level === 1 ? 21 : 18,
                fontWeight: '700',
                color: colors.ink,
                marginTop: 4,
              }}
            >
              <Inline text={block.text} />
            </Text>
          );
        }
        if (block.type === 'list') {
          return (
            <View key={key} accessibilityRole="list" style={{ gap: 6 }}>
              {block.items.map((item, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: list items have no ids and never reorder
                <View key={j} style={{ flexDirection: 'row', gap: 8 }}>
                  <Text importantForAccessibility="no" style={textStyle}>
                    •
                  </Text>
                  <Text style={[textStyle, { flex: 1 }]}>
                    <Inline text={item} />
                  </Text>
                </View>
              ))}
            </View>
          );
        }
        return (
          <Text key={key} style={textStyle}>
            <Inline text={block.text} />
          </Text>
        );
      })}
    </View>
  );
}

const textStyle = { fontSize: 16, lineHeight: 24, color: colors.ink } as const;

function Inline({ text }: { text: string }) {
  return (
    <>
      {inlineParts(text).map((part, i) =>
        part.href ? (
          <Text
            // biome-ignore lint/suspicious/noArrayIndexKey: parts of one line, in order
            key={i}
            accessibilityRole="link"
            onPress={() => void Linking.openURL(part.href ?? '')}
            style={{
              color: colors.leaf,
              textDecorationLine: 'underline',
              fontWeight: part.bold ? '700' : undefined,
            }}
          >
            {part.text}
          </Text>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts of one line, in order
          <Text key={i} style={part.bold ? { fontWeight: '700' } : undefined}>
            {part.text}
          </Text>
        ),
      )}
    </>
  );
}
