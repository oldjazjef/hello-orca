import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/access_tokens.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/demo/demo_backend.dart';
import 'package:orca_mobile/src/ui/access_tokens_screen.dart';

import '../support/localized_app.dart';

void main() {
  test('the client snippets carry the address and the token', () {
    const url = 'http://orca.local/api/mcp';
    expect(
      mcpSnippet(McpClient.claudeCode, url, 'orca_pat_x'),
      'claude mcp add --transport http hello-orca $url --header "Authorization: Bearer orca_pat_x"',
    );
    expect(
      mcpSnippet(McpClient.claudeDesktop, url, 't'),
      contains('--allow-http'),
    );
    expect(mcpSnippet(McpClient.cursor, url, 't'), contains('"Bearer t"'));
  });

  testWidgets('a token is created, shown once, copied and revoked', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(800, 2000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final copied = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          copied.add((call.arguments as Map)['text'] as String);
        }
        return null;
      },
    );
    final backend = DemoBackend(now: DateTime.utc(2026, 12, 16, 12));
    addTearDown(backend.close);
    final api = OrcaApiClient(
      baseUrl: demoBaseUrl,
      httpClient: backend,
      sessionCookie: demoSession,
    );
    await tester.pumpWidget(localizedApp(home: AccessTokensScreen(api: api)));
    await tester.pumpAndSettle();
    expect(find.text('Claude Code on my laptop'), findsOneWidget);

    await tester.tap(find.byKey(const Key('token-new')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('token-create')));
    await tester.pumpAndSettle();
    expect(find.text('Give the token a name.'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('token-name')), 'Desktop');
    await tester.tap(find.byKey(const Key('token-some-projects')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('token-create')));
    await tester.pumpAndSettle();
    expect(find.text('Choose at least one project.'), findsOneWidget);
    await tester.tap(find.byKey(const Key('token-all-projects')));
    await tester.tap(find.byKey(const Key('token-create')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('token-created')), findsOneWidget);
    expect(find.textContaining('claude mcp add'), findsOneWidget);
    await tester.tap(find.text('Copy').first);
    await tester.pumpAndSettle();
    expect(copied.single, startsWith('orca_pat_'));

    await tester.tap(find.byKey(const Key('token-done')));
    await tester.pumpAndSettle();
    expect(find.text('Desktop'), findsOneWidget);
    expect(find.textContaining('orca_pat_'), findsNothing);

    await tester.tap(find.widgetWithText(TextButton, 'Revoke').first);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(TextButton, 'Revoke').last);
    await tester.pumpAndSettle();
    expect(find.text('Revoked'), findsOneWidget);
  });
}
