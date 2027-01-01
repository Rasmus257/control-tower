// Each step reads the whole chat again, so the command's answer goes along with the notice.
const FOLLOWED =
  /^([a-z0-9-]+: (still working|working|done|failed|stopped|blocked|not found|its (PR|tests|worker) |it clashes |something was wrong )|tower: )[^]*/m
export const commandAnswer = async (notice: string, read: (file: string) => Promise<string>) => {
  const file = notice.match(/<output-file>([^<]+)<\/output-file>/)?.[1]
  const said = file && (await read(file)).match(FOLLOWED)?.[0].trim()
  return said
    ? `What that command printed, so there is no need to read its file. It is not from the user:\n${said.slice(0, 20_000)}`
    : ''
}
