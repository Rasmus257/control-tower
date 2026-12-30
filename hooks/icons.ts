// Every picture in the panel, drawn as SVG on 16 by 16.
export const AMBER = '#d9a13b'
export const RED = '#d9605a'
export const GRAY = '#8b919c'
export const ORANGE = '#d97757'
export const BLUE = '#5b9bd8'
const GREEN = '#4fa869'

const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`
export const ICON = {
  bell: svg(
    `<circle cx="8" cy="8" r="6.6" fill="${AMBER}"/><path d="M8 4.6v4" stroke="#fff"/><circle cx="8" cy="11.3" r="1" fill="#fff"/>`,
  ),
  check: svg(`<circle cx="8" cy="8" r="6.6" fill="${GREEN}"/><path d="M5.2 8.2l2 2 3.7-4.2" stroke="#fff"/>`),
  cross: svg(
    `<circle cx="8" cy="8" r="6.6" fill="${RED}"/><path d="M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2" stroke="#fff"/>`,
  ),
  stopped: svg(
    `<circle cx="8" cy="8" r="5.8" stroke="${GRAY}"/><path d="M6.1 6.1l3.8 3.8M9.9 6.1l-3.8 3.8" stroke="${GRAY}"/>`,
  ),
  ring: svg(`<circle cx="8" cy="8" r="5.8" stroke="${GRAY}" stroke-dasharray="2.6 3.4"/>`),
  clock: svg(`<circle cx="8" cy="8" r="5.8" stroke="${GRAY}"/><path d="M8 5v3.2l2 1.3" stroke="${GRAY}"/>`),
  branch: svg(
    `<circle cx="4.6" cy="3.4" r="1.7" stroke="${GRAY}"/><circle cx="4.6" cy="12.6" r="1.7" stroke="${GRAY}"/><circle cx="11.6" cy="5.4" r="1.7" stroke="${GRAY}"/><path d="M4.6 5.2v5.6M11.6 7.2c0 2.4-3.4 2-6.4 3.8" stroke="${GRAY}"/>`,
  ),
  live: svg(
    `<style>.p{transform-origin:8px 8px;animation:p 2.4s ease-out infinite}@keyframes p{0%{transform:scale(.5);opacity:.7}70%,to{transform:scale(1.25);opacity:0}}@media (prefers-reduced-motion:reduce){.p{animation:none;opacity:0}}</style><circle class="p" cx="8" cy="8" r="6" fill="${GREEN}"/><circle cx="8" cy="8" r="3.2" fill="${GREEN}"/>`,
  ),
}

export const calendar = (color: string) =>
  svg(
    `<rect x="2.2" y="3.2" width="11.6" height="10.6" rx="2.2" stroke="${color}"/><path d="M2.4 6.8h11.2M5.4 1.8v2.4M10.6 1.8v2.4" stroke="${color}"/>`,
  )

const STILL = '@media (prefers-reduced-motion:reduce){g{animation:none}}'
// Six soft turns of 60 degrees with a rest after each, and a small dip while it turns.
const BEAT = 2.4
const TURN = `<style>g{transform-origin:8px 8px}.d{animation:d ${BEAT}s ease-in-out infinite}.t{animation:t ${BEAT * 6}s cubic-bezier(.6,0,.3,1) infinite}@keyframes d{0%,60%,to{transform:scale(1)}28%{transform:scale(.84)}}@keyframes t{${[
  0, 1, 2, 3, 4, 5,
]
  .map(
    n =>
      `${((n * 100) / 6).toFixed(2)}%{transform:rotate(${n * 60}deg)}${(((n + 0.6) * 100) / 6).toFixed(2)}%{transform:rotate(${(n + 1) * 60}deg)}`,
  )
  .join('')}to{transform:rotate(360deg)}}${STILL}</style>`
const LIGHT = '<style>@media (prefers-color-scheme:light){[fill="#fff"]{fill:#111}}</style>'
// The makers' own logos, drawn on 24 by 24. OpenAI's is white, or black on a light theme. Paths from lobehub/lobe-icons (MIT).
const LOGO = {
  Claude: {
    color: ORANGE,
    path: 'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z',
  },
  OpenAI: {
    color: '#fff',
    path: 'M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z',
  },
}

/** Turns while the job runs, faded and still when it has stopped. */
export const logo = (name: keyof typeof LOGO, look: 'runs' | 'stopped' | 'still') =>
  svg(
    `${LIGHT}${look === 'runs' ? TURN : ''}<g class="d"><g class="t"><path transform="scale(.6667)" fill-rule="evenodd" fill="${look === 'stopped' ? GRAY : LOGO[name].color}" opacity="${look === 'stopped' ? 0.6 : 1}" d="${LOGO[name].path}"/></g></g>`,
  )

export const spinner = (color: string) =>
  svg(
    `<style>g{animation:t 1.1s linear infinite;transform-origin:8px 8px}@keyframes t{to{transform:rotate(360deg)}}${STILL}</style><circle cx="8" cy="8" r="5.8" stroke="${color}" stroke-opacity=".25"/><g><path d="M8 2.2a5.8 5.8 0 0 1 5.8 5.8" stroke="${color}"/></g>`,
  )

/** How much is left, as a small ring. */
export const ring = (left: number, color: string) =>
  svg(
    `<circle cx="8" cy="8" r="5.6" stroke="${GRAY}" stroke-opacity=".35" stroke-width="2.6"/><circle cx="8" cy="8" r="5.6" stroke="${color}" stroke-width="2.6" stroke-linecap="butt" pathLength="100" stroke-dasharray="${left} 100" transform="rotate(-90 8 8)"/>`,
  )
