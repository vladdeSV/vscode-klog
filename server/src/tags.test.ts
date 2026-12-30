import * as assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TextDocument } from 'vscode-languageserver-textdocument'
import { Position } from 'vscode-languageserver/node'
import {
  buildTagRenameEdits,
  findTagAtPosition,
  findTagOccurrences,
  normalizeTagNewName,
} from './tags'

function createDoc(text: string, uri = 'file:///test.klg'): TextDocument {
  return TextDocument.create(uri, 'klog', 1, text)
}

void describe('findTagOccurrences', async () => {
  await it('finds standalone, valued, unicode, and punctuation-adjacent tags', () => {
    const doc = createDoc([
      '2026-01-01',
      '#top-tag and (#paren_tag), #café-1.',
      '    9:00 - 10:00 #tag=val #color="#fff" #note=\'see #other\' #end',
    ].join('\n'))

    const occurrences = findTagOccurrences(doc)
    assert.deepEqual(
      occurrences.map(o => ({
        name: o.name,
        text: doc.getText(o.fullNameRange),
      })),
      [
        { name: 'top-tag', text: '#top-tag' },
        { name: 'paren_tag', text: '#paren_tag' },
        { name: 'café-1', text: '#café-1' },
        { name: 'tag', text: '#tag' },
        { name: 'color', text: '#color' },
        { name: 'note', text: '#note' },
        { name: 'end', text: '#end' },
      ],
    )
  })

  await it('ignores # inside URLs and non-tag words', () => {
    const doc = createDoc('    1h See https://example.com/#section and issue#123')
    assert.deepEqual(findTagOccurrences(doc), [])
  })
})

void describe('findTagAtPosition', async () => {
  const doc = createDoc('    9:00 - 10:00 #work=coding')

  await it('matches cursor anywhere on #name including edges', () => {
    assert.equal(findTagAtPosition(doc, Position.create(0, 17))?.name, 'work')
    assert.equal(findTagAtPosition(doc, Position.create(0, 18))?.name, 'work')
    assert.equal(findTagAtPosition(doc, Position.create(0, 20))?.name, 'work')
    assert.equal(findTagAtPosition(doc, Position.create(0, 22))?.name, 'work')
  })

  await it('does not match cursor inside =value or outside tag', () => {
    assert.equal(findTagAtPosition(doc, Position.create(0, 16)), undefined)
    assert.equal(findTagAtPosition(doc, Position.create(0, 23)), undefined)
    assert.equal(findTagAtPosition(doc, Position.create(0, 26)), undefined)
  })
})

void describe('normalizeTagNewName', async () => {
  await it('accepts names with or without leading #', () => {
    assert.equal(normalizeTagNewName('new-tag_1'), 'new-tag_1')
    assert.equal(normalizeTagNewName('#new-tag_1'), 'new-tag_1')
    assert.equal(normalizeTagNewName('#café'), 'café')
  })

  await it('rejects empty or invalid tag names', () => {
    assert.equal(normalizeTagNewName(''), undefined)
    assert.equal(normalizeTagNewName('#'), undefined)
    assert.equal(normalizeTagNewName('##double'), undefined)
    assert.equal(normalizeTagNewName('two words'), undefined)
    assert.equal(normalizeTagNewName('tag=val'), undefined)
    assert.equal(normalizeTagNewName('tag.name'), undefined)
  })
})

void describe('buildTagRenameEdits', async () => {
  await it('renames case-insensitively across CRLF documents and applies cleanly', () => {
    const doc1 = createDoc('2026-01-01\r\n#Work\r\n    1h #work=123 #work-sub', 'file:///a.klg')
    const doc2 = createDoc('2026-01-02\r\n    2h #no-match', 'file:///b.klg')

    const edits = buildTagRenameEdits([doc1, doc2], 'WORK', 'office')
    assert.deepEqual(Object.keys(edits), ['file:///a.klg'])

    const updated = TextDocument.applyEdits(doc1, edits['file:///a.klg'])
    assert.equal(updated, '2026-01-01\r\n#office\r\n    1h #office=123 #work-sub')
  })
})
