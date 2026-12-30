// The panel in a terminal: one size of text and no pictures, so rows of words and signs instead of cards.
import type { Elements } from 'claude-code'

import { linkName, NOTHING_GOING_ON, visibleRows, type Item, type Kind, type PlanRow, type Shown } from './content'

/** From this many columns on, a row fits on one line. */
const WIDE = 90
/** Above the prompt there is less room than beside the chat. */
const MAX_INLINE = 3

type Color = 'warning' | 'success' | 'error' | 'suggestion' | 'inactive'
const SIGNS: Record<Kind, [sign: string, color: Color]> = {
  'Needs you': ['!', 'warning'],
  Working: ['●', 'success'],
  Stopped: ['○', 'inactive'],
  Idle: ['○', 'inactive'],
  'Tests pass': ['✓', 'success'],
  'Changes asked for': ['!', 'warning'],
  'Tests fail': ['✗', 'error'],
  'Clashes with newer code': ['✗', 'error'],
  'No tests': ['○', 'inactive'],
  'Tests running': ['●', 'inactive'],
  'Not finished': ['○', 'inactive'],
  Date: ['◇', 'suggestion'],
  Done: ['✓', 'success'],
  Cancelled: ['✗', 'inactive'],
}

type Room = { columns: number; isInline: boolean }

export const terminalPane = (
  { Box, Text, Link, Button }: Elements['terminal'],
  { title: heading, stats, problem, plans, sections: all, expanded, toggle, openSettings, openChat }: Shown,
  { columns, isInline }: Room,
) => {
  const isWide = columns >= WIDE
  const sections = isInline ? all.filter(({ items }) => items.length > 0) : all
  const barWidth = isWide ? 20 : Math.max(6, Math.min(12, columns - 52))

  const planRow = ({ name, left, resets, others, isLow }: PlanRow) => {
    const full = Math.round((left / 100) * barWidth)
    return (
      <Text key={name} maxLines={1}>
        {name.padEnd(7)}
        <Text color={isLow ? 'error' : name === 'Claude' ? 'claude' : 'text'}>{'━'.repeat(full)}</Text>
        <Text color="inactive">{'─'.repeat(barWidth - full)}</Text>
        <Text color={isLow ? 'error' : undefined}>{` ${left}% left`}</Text>
        <Text dimColor>
          {[...others.map(model => `  ${model.name} ${model.left}%`), resets && `  ${resets}`].join('')}
        </Text>
      </Text>
    )
  }

  // The link comes before what can be missed: a terminal without links writes the whole address behind it.
  const factsOf = ({ right, sub, link, where }: Item) => {
    const facts = [
      [right, sub].filter(Boolean).join(' · '),
      link && <Link href={link} label={linkName(link)} />,
      where,
    ].filter(Boolean)
    return (
      facts.length > 0 && <Text dimColor>{facts.flatMap((fact, index) => (index === 0 ? [fact] : [' · ', fact]))}</Text>
    )
  }

  const itemRow = (item: Item) => {
    const { alt, title, now, chat } = item
    const [sign, color] = SIGNS[alt]
    const facts = factsOf(item)
    return (
      <Box flexWrap="nowrap" columnGap={1}>
        <Box flexShrink={0}>
          <Text color={color}>{sign}</Text>
        </Box>
        <Box flexDirection="column" flexGrow={1} flexShrink={1}>
          <Text maxLines={1}>
            {title}
            {isWide && facts && (
              <Text>
                {'  '}
                {facts}
              </Text>
            )}
          </Text>
          {!isWide && facts && <Text maxLines={1}>{facts}</Text>}
          {now && (
            <Text dimColor maxLines={1}>
              {now}
            </Text>
          )}
        </Box>
        {chat && openChat && (
          <Box flexShrink={0}>
            <Button key={`chat ${chat}`} label="Chat" onPress={() => openChat(chat)} />
          </Box>
        )}
      </Box>
    )
  }

  return (
    <Box flexDirection="column" rowGap={isInline ? 0 : 1}>
      <Box flexDirection="column">
        <Box flexWrap="nowrap" justifyContent="space-between" columnGap={1}>
          <Text maxLines={1}>
            <Text bold>{heading}</Text>
            <Text dimColor>{stats && `  ${stats}`}</Text>
          </Text>
          <Box flexShrink={0}>
            <Button key="settings" label="Settings" plain dimColor onPress={openSettings} />
          </Box>
        </Box>
        {plans.map(planRow)}
      </Box>
      {sections.map(({ name, items, max, count, empty }) => {
        const { rows, button } = visibleRows(items, isInline ? Math.min(max, MAX_INLINE) : max, expanded.includes(name))
        return (
          <Box key={name} flexDirection="column">
            <Text>
              <Text bold color={name === 'Needs you' && items.length > 0 ? 'warning' : undefined}>
                {name}
              </Text>
              <Text dimColor>{items.length === 0 ? `  ${empty}` : count && ` ${count}`}</Text>
            </Text>
            {rows.map(itemRow)}
            {button !== '' && (
              <Box paddingLeft={2}>
                <Button key={`more ${name}`} label={button} plain dimColor onPress={() => toggle(name)} />
              </Box>
            )}
          </Box>
        )
      })}
      {sections.length === 0 && <Text dimColor>{NOTHING_GOING_ON}</Text>}
      {problem !== '' && <Text color="error">{problem}</Text>}
    </Box>
  )
}
