import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/chat/markdown.dart';

void main() {
  test('inlineParts: bold, italic, code, links and @mentions', () {
    expect(
      inlineParts(
        'See **PR** and *soon* `main` [here](https://x.ch/a) @code https://y.ch/b.',
      ),
      const [
        InlinePart('See ', InlineStyle.plain),
        InlinePart('PR', InlineStyle.strong),
        InlinePart(' and ', InlineStyle.plain),
        InlinePart('soon', InlineStyle.em),
        InlinePart(' ', InlineStyle.plain),
        InlinePart('main', InlineStyle.code),
        InlinePart(' ', InlineStyle.plain),
        InlinePart('here', InlineStyle.link, href: 'https://x.ch/a'),
        InlinePart(' ', InlineStyle.plain),
        InlinePart('@code', InlineStyle.mention),
        InlinePart(' ', InlineStyle.plain),
        InlinePart('https://y.ch/b', InlineStyle.link, href: 'https://y.ch/b'),
        InlinePart('.', InlineStyle.plain),
      ],
    );
  });

  test('inlineParts: unclosed markers and javascript links stay text', () {
    expect(inlineParts('a ** b [x](javascript:alert)'), const [
      InlinePart('a ** b [x](javascript:alert)', InlineStyle.plain),
    ]);
  });

  test('richBlocks: heading, lists, code, quote, table, rule', () {
    final blocks = richBlocks('''
## Result
Line one
Line two

- a
- b
3. three
4. four

```ts
const x = 1;
```
> quoted
---
| Name | Value |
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

  test('codeTokens: keywords, strings, numbers, comments', () {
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

  test('codeTokens: diffs line by line', () {
    expect(codeTokens('@@ x\n+new\n-old', 'diff').map((t) => t.kind).toList(), [
      CodeTokenKind.meta,
      CodeTokenKind.added,
      CodeTokenKind.removed,
    ]);
  });

  test('inlineParts: job numbers and @job: mentions, not colours or words', () {
    expect(inlineParts('Done in #12, see (#3) and @job:#7'), const [
      InlinePart('Done in ', InlineStyle.plain),
      InlinePart('#12', InlineStyle.job, jobNumber: 12),
      InlinePart(', see (', InlineStyle.plain),
      InlinePart('#3', InlineStyle.job, jobNumber: 3),
      InlinePart(') and ', InlineStyle.plain),
      InlinePart('@job:#7', InlineStyle.job, jobNumber: 7),
    ]);
    expect(inlineParts('colour #fff and a#12 and #12abc'), const [
      InlinePart('colour #fff and a#12 and #12abc', InlineStyle.plain),
    ]);
  });
}
