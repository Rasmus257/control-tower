export const sum = list => {
  let total = 0
  let i = 0
  while (i < list.length) total += list[i++]
  return total
}
