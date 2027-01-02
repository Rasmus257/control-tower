// The panel in VS Code and the apps: cards with pictures.
import type { Elements, RenderChildren } from 'claude-code'

import { linkName, NOTHING_GOING_ON, SIGNS, visibleRows, type Item, type PlanRow, type Shown } from './content'
import { ICON, ORANGE } from './icons'

export const cardIn =
  (Box: Elements['vscode']['Box']) => (color: 'warning' | 'userMessageBackground', rows: RenderChildren) => (
    <Box
      flexDirection="column"
      rowGap={0.4}
      paddingX={1.5}
      paddingY={0.5}
      borderStyle="round"
      borderColor={color}
      backgroundColor="userMessageBackground"
    >
      {rows}
    </Box>
  )

export const cardsPane = (
  { Box, Text, Link, Button, Svg }: Elements['vscode'],
  { title: heading, repo, stats, problem, plans, sections, expanded, toggle, openSettings, openChat, askFor }: Shown,
) => {
  // The words beside a picture say what it means, so its own text is only what stands there when VS Code cannot draw it. Without any,
  // VS Code writes a whole sentence there.
  const picture = (source: string, sign = ' ', size = 16) => (
    <Svg source={source} alt={sign} width={size} height={size} />
  )
  const card = cardIn(Box)

  const planRow = ({ name, left, resets, others, isLow, icon }: PlanRow) => (
    <Box key={name} flexWrap="nowrap" columnGap={1} alignItems="flex-start">
      <Box paddingTop={0.1} flexShrink={0}>
        {picture(icon)}
      </Box>
      <Box flexDirection="column" flexGrow={1} flexShrink={1} rowGap={0.2}>
        <Box justifyContent="space-between">
          <Text>{name}</Text>
          <Text color={isLow ? 'error' : undefined}>{left}% left</Text>
        </Box>
        <Box height={0.3} backgroundColor="promptBorder">
          <Box
            height={0.3}
            width={`${left}%`}
            backgroundColor={isLow ? 'error' : name === 'Claude' ? ORANGE : 'text'}
          />
        </Box>
        <Box flexWrap="nowrap" justifyContent="space-between" columnGap={1}>
          <Text dimColor maxLines={1}>
            {resets}
          </Text>
          {others.map(model => (
            <Box flexShrink={0} flexWrap="nowrap" columnGap={0.6} alignItems="center">
              <Text dimColor>{model.name}</Text>
              {picture(model.icon, ' ', 12)}
              <Text dimColor={!model.isLow} color={model.isLow ? 'error' : undefined}>
                {model.left}%
              </Text>
            </Box>
          ))}
        </Box>
      </Box>
    </Box>
  )

  const itemRow = ({ icon, alt, title, sub, now, where, right, link, chat, asks }: Item, maxLines: number) => (
    <Box flexWrap="nowrap" columnGap={1} alignItems="flex-start">
      <Box paddingTop={0.1} flexShrink={0}>
        {picture(icon, SIGNS[alt][0])}
      </Box>
      <Box flexDirection="column" flexGrow={1} flexShrink={1}>
        <Text maxLines={maxLines}>{title}</Text>
        {sub !== '' && (
          <Text dimColor maxLines={1}>
            {sub}
          </Text>
        )}
        {now && (
          <Text dimColor maxLines={1}>
            {now}
          </Text>
        )}
        {where && (
          <Box flexWrap="nowrap" columnGap={0.5} alignItems="center">
            <Box flexShrink={0}>{picture(ICON.branch, ' ', 12)}</Box>
            <Text dimColor maxLines={1}>
              {where}
            </Text>
          </Box>
        )}
      </Box>
      {right && (
        <Box flexShrink={0}>
          <Text dimColor>{right}</Text>
        </Box>
      )}
      {link && (
        <Box flexShrink={0}>
          <Link href={link} label={linkName(link)} />
        </Box>
      )}
      {asks && (
        <Box flexShrink={0}>
          <Button key={`ask ${asks}`} label="Answer" onPress={() => askFor(asks)} />
        </Box>
      )}
      {!asks && chat && openChat && (
        <Box flexShrink={0}>
          <Button key={`chat ${chat}`} label="Chat" plain onPress={() => openChat(chat)} />
        </Box>
      )}
    </Box>
  )

  return (
    <Box flexDirection="column" rowGap={0.8}>
      <Box flexWrap="nowrap" justifyContent="space-between" alignItems="flex-start" columnGap={1}>
        <Box flexDirection="column" flexShrink={1}>
          {repo ? (
            <Link href={`https://github.com/${repo}`}>
              <Text bold>{heading}</Text>
            </Link>
          ) : (
            <Text bold>{heading}</Text>
          )}
          {stats !== '' && (
            <Text dimColor maxLines={1}>
              {stats}
            </Text>
          )}
        </Box>
        <Box flexShrink={0}>
          <Button key="settings" label="⚙" onPress={openSettings} />
        </Box>
      </Box>
      {plans.length > 0 && card('userMessageBackground', plans.map(planRow))}
      {sections.map(({ name, items, max, count, empty }) => {
        const { rows, button } = visibleRows(items, max, expanded.includes(name))
        const isUrgent = name === 'Needs you' && items.length > 0
        return (
          <Box key={name} flexDirection="column" rowGap={0.3}>
            <Box columnGap={0.6} alignItems="center">
              <Text dimColor>{name}</Text>
              {name === 'Working' && count !== '' && picture(ICON.live)}
              {count !== '' && <Text>{count}</Text>}
            </Box>
            {card(isUrgent ? 'warning' : 'userMessageBackground', [
              items.length === 0 && <Text dimColor>{empty}</Text>,
              ...rows.map(item => itemRow(item, isUrgent ? 2 : 1)),
              button !== '' && (
                <Box>
                  <Button key={`more ${name}`} label={button} plain onPress={() => toggle(name)} />
                </Box>
              ),
            ])}
          </Box>
        )
      })}
      {sections.length === 0 && <Text dimColor>{NOTHING_GOING_ON}</Text>}
      {problem !== '' && <Text color="error">{problem}</Text>}
    </Box>
  )
}
