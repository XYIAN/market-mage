import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..', '..')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.(tsx?|s?css)$/.test(name) ? [path] : []
  })
}

describe('PrimeIcons classes', () => {
  it('every pi-* class used in src exists in the installed primeicons.css', () => {
    const css = readFileSync(
      join(root, 'node_modules', 'primeicons', 'primeicons.css'),
      'utf8'
    )
    const defined = new Set(
      [...css.matchAll(/\.(pi-[a-z0-9-]+)/g)].map((match) => match[1])
    )

    const missing: string[] = []
    for (const file of sourceFiles(join(root, 'src'))) {
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/\bpi-[a-z0-9-]+/g)) {
        if (!defined.has(match[0])) {
          missing.push(`${file.slice(root.length + 1)}: ${match[0]}`)
        }
      }
    }

    expect(missing).toEqual([])
  })
})
