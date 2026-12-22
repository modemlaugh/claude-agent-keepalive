// docs/design.md, "The folders": how a folder's path is written in the report.
import { describe, expect, test } from 'claude-code/testing'
import { adviceOf, folderName, placesOf } from '../hooks/core/optimize'
import type { PlaceEnv } from '../hooks/core/optimize'
import { U, Y, places } from './optimize-fixtures'

const placesFor = (env: Partial<PlaceEnv>) =>
  placesOf({
    CLAUDE_CONFIG_DIR: undefined,
    HOME: undefined,
    USERPROFILE: undefined,
    TMPDIR: undefined,
    TEMP: undefined,
    TMP: undefined,
    ...env,
  })

describe('The temporary folders', () => {
  test('are found with and without a slash at the end, and on Windows', () => {
    const named = placesFor({ TMPDIR: '/scratch/t/', TEMP: 'C:\\Users\\u\\Temp\\', TMP: '/' })
    const temporary = ['/tmp', '/tmp/', '/scratch/t', '/scratch/t/x', 'C:\\Users\\u\\Temp', 'C:\\Users\\u\\Temp\\x', 'C:/Users/u/Temp/x']
    for (const path of temporary) expect(folderName(path, named), path).toBe('temporary folders')
    expect([folderName('/scratch/tt', named), folderName('C:\\Users\\u', named), folderName('/p', named)]).toEqual([
      '"/scratch/tt"',
      '"C:\\Users\\u"',
      '"/p"',
    ])
  })

  test('are not named by a root that is empty, relative or a disk\'s own', () => {
    const named = placesFor({ TMPDIR: '', TEMP: 'tmp', TMP: 'C:\\' })
    expect(['tmp/x', 'C:\\p', '/p'].map((path) => folderName(path, named))).toEqual(['"tmp/x"', '"C:\\p"', '"/p"'])
  })

  test('are compared with the letters\' case, and are whole folders', () => {
    expect([folderName('/Tmp', places), folderName('/tmpfiles', places)]).toEqual(['"/Tmp"', '"/tmpfiles"'])
  })
})

describe('A folder\'s path in the report', () => {
  test('has ~ for the home folder', () => {
    const names = ['/home/u', '/home/u/w', '/home/user2', '/x/home/u'].map((path) => folderName(path, places))
    expect(names).toEqual(['"~"', '"~/w"', '"/home/user2"', '"/x/home/u"'])
    expect(folderName('C:\\Users\\u\\w', placesFor({ USERPROFILE: 'C:\\Users\\u' }))).toBe('"~\\w"')
  })

  test('keeps its start when the home folder is empty or /', () => {
    expect(folderName('/p/a', placesFor({}))).toBe('"/p/a"')
    expect(folderName('/p/a', placesFor({ HOME: '/' }))).toBe('"/p/a"')
  })

  test('has no control character and no double quote', () => {
    expect(folderName('/p/a\nb\u0007c\u001b[31m\u202ed\u2028e"f', places)).toBe('"/p/a?b?c?[31m?d?e\'f"')
    expect(folderName('/p/\u2029\ud800é😀', places)).toBe('"/p/??é😀"')
  })

  test('of 200 characters stays, and one of 201 is cut in the middle', () => {
    const whole = `/${'x'.repeat(199)}`
    expect(folderName(whole, places)).toBe(`"${whole}"`)
    const over = `/${'a'.repeat(98)}bb${'c'.repeat(100)}`
    expect(folderName(over, places)).toBe(`"/${'a'.repeat(98)}…${'c'.repeat(100)}"`)
  })

  test('is cut between characters, not inside one', () => {
    const name = folderName(`/${'😀'.repeat(300)}`, places)
    expect(name).toBe(`"/${'😀'.repeat(98)}…${'😀'.repeat(100)}"`)
    expect([...name.slice(1, -1)].length).toBe(200)
  })
})

test('drive paths compare all letters without case, while POSIX paths keep case', () => {
  const named = placesFor({ USERPROFILE: 'C:\\Users\\jane', TEMP: 'C:\\Users\\jane\\Temp' })
  for (const path of ['c:\\Users\\jane\\w', 'c:\\USERS\\JANE\\w'])
    expect(folderName(path, named)).toBe('"~\\w"')
  expect(folderName('c:\\USERS\\JANE\\TEMP\\run', named)).toBe('temporary folders')
})

test('the temporary folders are one, also in other letters on a drive', () => {
  const named = placesFor({ USERPROFILE: 'C:\\Users\\jane', TEMP: 'C:\\Users\\jane\\Temp' })
  const headless = { kind: 'headless' } as const
  const base = [1, 2, 3, 4, 5, 6].map((n) => U(`C:/p/u${n}`, 2, headless))
  const temporary = [1, 2, 3].map((n) => Y(`c:/USERS/JANE/TEMP/run-${n}`, 2, 0, headless))
  expect(adviceOf([...base, ...temporary], named).groups[0]!.advice.exceptions.map((one) => one.folder)).toEqual(['temporary folders'])
})

test('two spellings of a folder on a drive are one exception, with the costs added, in either order', () => {
  const named = placesFor({})
  const headless = { kind: 'headless' } as const
  const base = [1, 2, 3, 4, 5, 6].map((n) => U(`C:/p/u${n}`, 2, headless))
  const mixed = [...base, Y('c:/p/Work', 2, 0, headless), Y('C:/P/WORK', 2, 0, headless)]
  for (const runs of [mixed, [...mixed].reverse()]) {
    const exceptions = adviceOf(runs, named).groups[0]!.advice.exceptions
    expect(exceptions).toEqual([{ folder: '"C:/P/WORK"', saving: 7_200_000 }])
  }
  const apart = adviceOf([...base, Y('/p/a', 2, 0, headless), Y('/p/A', 2, 0, headless)], named)
  expect(apart.groups[0]!.advice.exceptions.map((one) => one.folder)).toEqual(['"/p/A"', '"/p/a"'])
})
