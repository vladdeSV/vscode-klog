import { TextDocument } from 'vscode-languageserver-textdocument'
import { Position, Range, TextEdit } from 'vscode-languageserver/node'

export interface TagOccurrence {
  name: string
  nameRange: Range
  fullNameRange: Range
}

const TAG_PATTERN = /(?<=^|[\s(["'])#([\p{L}\d_-]+)(?:=(?:[\p{L}\d_-]+|"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'))?/gmu
const VALID_TAG_NAME_PATTERN = /^[\p{L}\d_-]+$/u

/**
 * Find all klog tag occurrences in a document, preserving tag value boundaries
 * so `#` inside quoted values or URLs is not treated as a standalone tag.
 */
export function findTagOccurrences(document: TextDocument): TagOccurrence[] {
  const text = document.getText()
  const occurrences: TagOccurrence[] = []
  TAG_PATTERN.lastIndex = 0

  let match: RegExpExecArray | null
  while ((match = TAG_PATTERN.exec(text)) !== null) {
    const name = match[1]
    const hashOffset = match.index
    const nameStartOffset = hashOffset + 1
    const nameEndOffset = nameStartOffset + name.length

    occurrences.push({
      name,
      nameRange: Range.create(
        document.positionAt(nameStartOffset),
        document.positionAt(nameEndOffset),
      ),
      fullNameRange: Range.create(
        document.positionAt(hashOffset),
        document.positionAt(nameEndOffset),
      ),
    })
  }

  return occurrences
}

/**
 * Find the tag whose `#name` portion contains the given cursor position.
 * Cursors inside a tag's `=value` suffix do not match.
 */
export function findTagAtPosition(document: TextDocument, position: Position): TagOccurrence | undefined {
  const offset = document.offsetAt(position)

  for (const occurrence of findTagOccurrences(document)) {
    const startOffset = document.offsetAt(occurrence.fullNameRange.start)
    const endOffset = document.offsetAt(occurrence.fullNameRange.end)
    if (offset >= startOffset && offset <= endOffset) {
      return occurrence
    }
  }

  return undefined
}

/**
 * Normalize and validate a user-provided new tag name (with or without leading `#`).
 */
export function normalizeTagNewName(rawNewName: string): string | undefined {
  const trimmed = rawNewName.startsWith('#') ? rawNewName.slice(1) : rawNewName
  if (!VALID_TAG_NAME_PATTERN.test(trimmed)) {
    return undefined
  }
  return trimmed
}

/**
 * Build workspace text edits renaming all case-insensitive occurrences of
 * `targetTagName` across the given documents while preserving any `=value` suffix.
 */
export function buildTagRenameEdits(
  documents: readonly TextDocument[],
  targetTagName: string,
  newTagName: string,
): Record<string, TextEdit[]> {
  const targetLower = targetTagName.toLowerCase()
  const changes: Record<string, TextEdit[]> = {}

  for (const document of documents) {
    const edits: TextEdit[] = []
    for (const occurrence of findTagOccurrences(document)) {
      if (occurrence.name.toLowerCase() === targetLower) {
        edits.push(TextEdit.replace(occurrence.nameRange, newTagName))
      }
    }
    if (edits.length > 0) {
      changes[document.uri] = edits
    }
  }

  return changes
}
