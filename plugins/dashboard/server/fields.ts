// A parsed file's values read one by one: what has another shape is null, never a guess.
export type Fields = Record<string, unknown>

export const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
export const filled = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null)
export const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])
export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** A JSON file's object, null when it holds none or was caught mid-write. */
export function objectOf(text: string): Fields | null {
  try {
    const value: unknown = JSON.parse(text)
    return isFields(value) ? value : null
  } catch {
    return null
  }
}
