// The settings, in the place of the overview. The same everywhere, only a terminal has no cards and no pictures.
import type { Elements, RenderChildren } from 'claude-code'

import { capital } from '../src/shared'
import type { ModelRow, Plan, SettingsSeen } from '../types'
import { cardIn } from './cards'
import { logo } from './icons'

export type SettingsShown = SettingsSeen & {
  isTerminal: boolean
  /** The parts whose (i) is pressed. */
  expanded: string[]
  toggle: (part: string) => void
  plans: readonly Plan[]
  /** The part of the jobs that Claude builds, from 0 to 1. */
  share: number | null
  showsEmpty: boolean
  toggleEmpty: () => void
  save: (...change: string[]) => void
  back: () => void
}

/** What the (i) beside each part says. Pressed and not hovered, because VS Code has no hover in a panel. */
const ABOUT = {
  Panel: ['Needs you, Working and Idle stay when they are empty, and say so. Turn it off to hide them.'],
  'Your plans': [
    'Tower sees by itself which plans you have. It shares the jobs by how big each plan is, what is left of it and when it fills up again.',
    'What you say for a job wins, and so do your own rules.',
  ],
  'Claude models': [
    'Tower gives every job a size, and the size picks the model. You can pick what your account has.',
    'Easy: a text, a colour, a rename.',
    'Clear: it is known what has to change, and where.',
    'Normal: everything else, and how things look.',
    'Hard: a mistake would be expensive.',
  ],
  'Astra models': ['Builds when a job goes to GPT, and reviews what Claude builds.'],
  'GPT build rights': ["Reviews and Git keep Tower's rights."],
  Security: [
    'Looks for holes: finds them and fixes none. Mythos is the best at this, and costs twice as much as Opus.',
    "Builds: fixes a hole that is known, or changes logins, permissions, secrets or access to people's data.",
    'Claude does both. Astra only reviews.',
  ],
  'Your rules': ['From AGENTS.md in your folder. They win over the rules Tower comes with. Tell Tower what to change.'],
  'Your folder': ['Your board, rules, models and reports. An update never touches them.'],
}

export const settingsPane = (
  { Box, Text, Button, Select, Markdown, Svg }: Elements['vscode'],
  { isTerminal, expanded, toggle, data, problem, plans, share, showsEmpty, toggleEmpty, save, back }: SettingsShown,
) => {
  const card = cardIn(Box)
  const part = (name: keyof typeof ABOUT, rows: RenderChildren, icon = '') =>
    isTerminal ? (
      <Box key={name} flexDirection="column">
        <Text bold>{name}</Text>
        <Text dimColor>{ABOUT[name].join(' ')}</Text>
        {rows}
      </Box>
    ) : (
      <Box key={name} flexDirection="column" rowGap={0.3}>
        <Box columnGap={0.6} alignItems="center">
          {icon !== '' && <Svg source={icon} alt=" " width={14} height={14} />}
          <Text dimColor>{name}</Text>
          <Button key={`about ${name}`} label="ⓘ" plain dimColor onPress={() => toggle(name)} />
        </Box>
        {expanded.includes(name) && ABOUT[name].map(line => <Text dimColor>{line}</Text>)}
        {card('userMessageBackground', rows)}
      </Box>
    )
  const row = (name: string, about: string, control: RenderChildren) => (
    <Box
      key={name}
      flexWrap="wrap"
      justifyContent="space-between"
      alignItems={isTerminal ? 'flex-start' : 'center'}
      columnGap={1}
    >
      <Box flexShrink={0} flexDirection={isTerminal ? 'row' : 'column'} columnGap={1}>
        <Text>{name}</Text>
        {about !== '' && <Text dimColor>{about}</Text>}
      </Box>
      <Box flexShrink={0}>{control}</Box>
    </Box>
  )
  const modelRow = (name: string, builder: string, { size, model, effort, options }: ModelRow) =>
    row(
      name,
      `${effort} effort`,
      <Select
        key={`${builder} ${size}`}
        options={options}
        value={model}
        onSelect={picked => save(size, builder, picked)}
      />,
    )
  const isSecurity = ({ size }: ModelRow) => size === 'audit' || size === 'security'
  const models = (builder: string, rows: ModelRow[]) =>
    rows.filter(one => !isSecurity(one)).map(one => modelRow(capital(one.size), builder, one))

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
      {plans.length > 0 &&
        part(
          'Your plans',
          <Box flexDirection="column" rowGap={isTerminal ? 0 : 0.5}>
            {plans.map(({ name, label }) => row(name, '', <Text>{label ?? 'Not known'}</Text>))}
            {share !== null && <Text dimColor>{`About ${Math.round(share * 10)} of 10 new jobs go to Claude`}</Text>}
          </Box>,
        )}
      {data && part('Claude models', models('claude', data.claude), logo('Claude', 'still'))}
      {data && data.astra.length > 0 && part('Astra models', models('astra', data.astra), logo('OpenAI', 'still'))}
      {data &&
        data.astra.length > 0 &&
        part(
          'GPT build rights',
          <Box flexDirection="column" rowGap={0.5}>
            {row(
              'On start or resume',
              '',
              <Select
                key="rights"
                options={data.rights.options}
                value={data.rights.value}
                onSelect={picked => save('rights', picked)}
              />,
            )}
            <Text>{data.rights.warning}</Text>
          </Box>,
        )}
      {data &&
        part('Security', [
          ...data.claude
            .filter(isSecurity)
            .map(one => modelRow(one.size === 'audit' ? 'Claude looks for holes' : 'Claude builds', 'claude', one)),
          ...data.astra.filter(isSecurity).map(one => modelRow('Astra reviews', 'astra', one)),
        ])}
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
