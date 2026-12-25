import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// 이 저장소는 공개된다. 코드와 시험의 주석에는 까닭만 적고, 사용자가 한 말을 따옴표로 옮기지 않는다.
const root = join(import.meta.dir, '..')
const QUOTED = /대표(님)?( ?\d{1,2}-\d{1,2})?\s?:?\s?["“]/

test('주석에 대표의 말을 따옴표로 옮겨 적지 않는다', () => {
  const files = Bun.spawnSync(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '*.swift', '*.ts', '*.tsx', '*.css', '*.sh'], { cwd: root })
    .stdout.toString().split('\n').filter(f => f && !f.endsWith('public-comments.test.ts'))
  expect(files.length).toBeGreaterThan(300)
  const hits: string[] = []
  for (const file of files) {
    let text: string
    try { text = readFileSync(join(root, file), 'utf8') } catch { continue }
    text.split('\n').forEach((line, i) => {
      const comment = line.match(/(^|\s)(\/\/|\/\*|\*|#)\s?.*/)?.[0]
      if (comment && QUOTED.test(comment)) hits.push(`${file}:${i + 1}`)
    })
  }
  expect(hits).toEqual([])
})

test('검사가 실제로 잡아낸다', () => {
  for (const line of ['대표 1-2 "예"', '대표님 “예”', '(대표 11-30 "예")', '(대표 1-2: "예")']) expect(QUOTED.test(line)).toBe(true)
  for (const line of ['대표 1-2: 까닭', '대표 원문 “예”']) expect(QUOTED.test(line)).toBe(false)
})
