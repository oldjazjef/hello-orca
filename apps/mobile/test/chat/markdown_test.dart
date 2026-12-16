import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/chat/markdown.dart';

void main() {
  test('inlineParts: fett, kursiv, Code, Links und @mentions', () {
    expect(
      inlineParts(
        'Siehe **PR** und *bald* `main` [hier](https://x.ch/a) @code https://y.ch/b.',
      ),
      const [
        InlinePart('Siehe ', InlineStyle.plain),
        InlinePart('PR', InlineStyle.strong),
        InlinePart(' und ', InlineStyle.plain),
        InlinePart('bald', InlineStyle.em),
        InlinePart(' ', InlineStyle.plain),
        InlinePart('main', InlineStyle.code),
        InlinePart(' ', InlineStyle.plain),
        InlinePart('hier', InlineStyle.link, href: 'https://x.ch/a'),
        InlinePart(' ', InlineStyle.plain),
        InlinePart('@code', InlineStyle.mention),
        InlinePart(' ', InlineStyle.plain),
        InlinePart('https://y.ch/b', InlineStyle.link, href: 'https://y.ch/b'),
        InlinePart('.', InlineStyle.plain),
      ],
    );
  });

  test(
    'inlineParts: nicht geschlossene Marker und javascript-Links bleiben Text',
    () {
      expect(inlineParts('a ** b [x](javascript:alert)'), const [
        InlinePart('a ** b [x](javascript:alert)', InlineStyle.plain),
      ]);
    },
  );

  test('richBlocks: Überschrift, Listen, Code, Zitat, Tabelle, Linie', () {
    final blocks = richBlocks('''
## Ergebnis
Zeile eins
Zeile zwei

- a
- b
3. drei
4. vier

```ts
const x = 1;
```
> zitiert
---
| Name | Wert |
| --- | --- |
| a | 1 |
''');
    expect(blocks.map((block) => block.runtimeType).toList(), [
      HeadingBlock,
      ParagraphBlock,
      ListBlock,
      ListBlock,
      CodeBlock,
      QuoteBlock,
      RuleBlock,
      TableBlock,
    ]);
    expect((blocks[1] as ParagraphBlock).lines, hasLength(2));
    final ordered = blocks[3] as ListBlock;
    expect(ordered.ordered, isTrue);
    expect(ordered.start, 3);
    final code = blocks[4] as CodeBlock;
    expect(code.language, 'ts');
    expect(code.text, 'const x = 1;');
    final table = blocks[7] as TableBlock;
    expect(table.header, hasLength(2));
    expect(table.rows.single.last, const [InlinePart('1', InlineStyle.plain)]);
  });

  test('codeTokens: Schlüsselwörter, Zeichenketten, Zahlen, Kommentare', () {
    final tokens = codeTokens("const a = 'x'; // b\nreturn 42", 'ts');
    expect(
      tokens.where((t) => t.kind == CodeTokenKind.keyword).map((t) => t.text),
      ['const', 'return'],
    );
    expect(
      tokens.firstWhere((t) => t.kind == CodeTokenKind.string).text,
      "'x'",
    );
    expect(tokens.firstWhere((t) => t.kind == CodeTokenKind.number).text, '42');
    expect(
      tokens.firstWhere((t) => t.kind == CodeTokenKind.comment).text,
      '// b',
    );
  });

  test('codeTokens: Diffs zeilenweise', () {
    expect(codeTokens('@@ x\n+neu\n-alt', 'diff').map((t) => t.kind).toList(), [
      CodeTokenKind.meta,
      CodeTokenKind.added,
      CodeTokenKind.removed,
    ]);
  });
}
