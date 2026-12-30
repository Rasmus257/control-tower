// The settings, in the place of the overview. The same everywhere, only a terminal has no cards.
import type { Elements, RenderChildren } from 'claude-code'

import { capital } from '../src/shared'
import type { Models, Settings } from '../types'
import { cardIn } from './cards'

export type SettingsShown = {
  data: Settings | null
  problem: string
  showsEmpty: boolean
  toggleEmpty: () => void
  pickModel: (size: string, builder: string, model: string) => void
  back: () => void
}

export const settingsPane = (
  { Box, Text, Button, Select, Markdown }: Pick<Elements['vscode'], 'Box' | 'Text' | 'Button' | 'Select' | 'Markdown'>,
  { data, problem, showsEmpty, toggleEmpty, pickModel, back }: SettingsShown,
  isTerminal: boolean,
) => {
  const card = cardIn(Box)
  const part = (name: string, rows: RenderChildren) => (
    <Box key={name} flexDirection="column" rowGap={isTerminal ? 0 : 0.3}>
      <Text bold={isTerminal} dimColor={!isTerminal}>
        {name}
      </Text>
      {isTerminal ? rows : card('userMessageBackground', rows)}
    </Box>
  )
  const row = (name: string, about: string, control: RenderChildren) => (
    <Box
      key={name}
      flexWrap="nowrap"
      justifyContent="space-between"
      alignItems={isTerminal ? 'flex-start' : 'center'}
      columnGap={1}
    >
      <Box flexDirection={isTerminal ? 'row' : 'column'} columnGap={1}>
        <Text>{name}</Text>
        {about !== '' && <Text dimColor>{about}</Text>}
      </Box>
      <Box flexShrink={0}>{control}</Box>
    </Box>
  )
  const models = (name: string, builder: string, { sizes, options }: Models) =>
    sizes.length > 0 &&
    part(
      name,
      sizes.map(({ size, model, effort }) =>
        row(
          capital(size),
          `${effort} effort`,
          <Select
            key={`${builder} ${size}`}
            options={options}
            value={model}
            onSelect={picked => pickModel(size, builder, picked)}
          />,
        ),
      ),
    )

  return (
    <Box flexDirection="column" rowGap={isTerminal ? 1 : 0.8}>
      <Box flexWrap="nowrap" justifyContent="space-between" alignItems="center">
        <Text bold>Settings</Text>
        <Button key="back" label="Back" onPress={back} />
      </Box>
      {part(
        'Panel',
        row('Show empty sections', '', <Button key="empty" label={showsEmpty ? 'On' : 'Off'} onPress={toggleEmpty} />),
      )}
      {data && models('Claude models', 'claude', data.claude)}
      {data && models('Astra models', 'astra', data.astra)}
      {data &&
        part(
          'Your rules',
          data.rules ? (
            <Markdown text={data.rules} />
          ) : (
            <Text dimColor>
              None yet. Tell Tower how you want things, for example: merge small fixes yourself when the tests pass.
            </Text>
          ),
        )}
      {data && part('Your folder', <Text>{data.home}</Text>)}
      {!data && (problem ? <Text color="error">{problem}</Text> : <Text dimColor>Looking...</Text>)}
    </Box>
  )
}
