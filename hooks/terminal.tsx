// The panel in a terminal: one size of text and no pictures, so rows of words and signs instead of cards.
import type { Elements } from 'claude-code'

import { linkName, type Item, type planRows, type Section } from './content'

/** From here on a row fits on one line. */
const WIDE = 90

type Color = 'warning' | 'success' | 'error' | 'suggestion' | 'inactive'
const SIGNS: Record<string, [sign: string, color: Color]> = {
  'Needs you': ['!', 'warning'], Working: ['●', 'success'], Stopped: ['○', 'inactive'], Idle: ['○', 'inactive'],
  'Tests pass': ['✓', 'success'], 'Changes asked for': ['!', 'warning'], 'Tests fail': ['✗', 'error'], 'Clashes with newer code': ['✗', 'error'],
  'No tests': ['○', 'inactive'], 'Tests running': ['●', 'inactive'], 'Not finished': ['○', 'inactive'],
  Date: ['◇', 'suggestion'], Done: ['✓', 'success'], Cancelled: ['✗', 'inactive'],
}

type Shown = {
  name: string; stats: string; error: string; columns: number; isInline: boolean
  bars: ReturnType<typeof planRows>; list: Section[]; open: string[]
  onChat: (session: string) => void; onMore: (section: string) => void
}

export const terminalPane = ({ Box, Text, Link, Button }: Elements['terminal'], { name, stats, error, columns, isInline, bars, list, open, onChat, onMore }: Shown) => {
  const isWide = columns >= WIDE, bar = isWide ? 20 : Math.max(6, Math.min(12, columns - 52))

  const planRow = ({ name, left, resets, others, isLow }: Shown['bars'][number]) => {
    const full = Math.round(left / 100 * bar)
    return (
      <Text key={name} maxLines={1}>
        {name.padEnd(7)}<Text color={isLow ? 'error' : name === 'Claude' ? 'claude' : 'text'}>{'━'.repeat(full)}</Text><Text color="inactive">{'─'.repeat(bar - full)}</Text>
        <Text color={isLow ? 'error' : undefined}>{` ${left}% left`}</Text>
        <Text dimColor>{[...others.map(other => `  ${other.name} ${other.left}%`), resets && `  ${resets}`].join('')}</Text>
      </Text>
    )
  }

  const itemRow = (item: Item) => {
    const [sign, color] = SIGNS[item.alt] ?? ['·', 'inactive'], about = [item.right, item.sub].filter(Boolean).join(' · ')
    // The link comes before what can be missed: a terminal without links writes the whole address behind it.
    const facts = (about !== '' || item.link || item.where) && (
      <Text dimColor>{about}{item.link && <Text>{about && ' · '}<Link href={item.link} label={linkName(item.link)} /></Text>}{item.where && `${about || item.link ? ' · ' : ''}${item.where}`}</Text>
    )
    return (
      <Box flexWrap="nowrap" columnGap={1}>
        <Box flexShrink={0}><Text color={color}>{sign}</Text></Box>
        <Box flexDirection="column" flexGrow={1} flexShrink={1}>
          <Text maxLines={1}>{item.title}{isWide && facts && <Text>{'  '}{facts}</Text>}</Text>
          {!isWide && facts && <Text maxLines={1}>{facts}</Text>}
          {item.now && <Text dimColor maxLines={1}>{item.now}</Text>}
        </Box>
        {item.chat && <Box flexShrink={0}><Button key={`chat ${item.chat}`} label="Chat" onPress={() => onChat(item.chat!)} /></Box>}
      </Box>
    )
  }

  return (
    <Box flexDirection="column" rowGap={isInline ? 0 : 1}>
      <Box flexDirection="column">
        <Text maxLines={1}><Text bold>{name}</Text><Text dimColor>{stats && `  ${stats}`}</Text></Text>
        {bars.map(planRow)}
      </Box>
      {list.length === 0 && <Text dimColor>Nothing going on. Tell Tower what you want done.</Text>}
      {list.map(({ name, items, max, count }) => {
        const most = isInline ? Math.min(max, 3) : max, isOpen = open.includes(name)
        return (
          <Box key={name} flexDirection="column">
            <Text><Text bold color={name === 'Needs you' ? 'warning' : undefined}>{name}</Text><Text dimColor>{count && ` ${count}`}</Text></Text>
            {items.slice(0, isOpen ? undefined : most).map(itemRow)}
            {items.length > most && <Box paddingLeft={2}><Button key={`more ${name}`} label={isOpen ? 'Show less' : `and ${items.length - most} more`} plain dimColor onPress={() => onMore(name)} /></Box>}
          </Box>
        )
      })}
      {error !== '' && <Text color="error">Could not refresh: {error}</Text>}
    </Box>
  )
}
