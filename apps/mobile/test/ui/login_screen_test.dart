import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/session/instance_catalog.dart';
import 'package:orca_mobile/src/ui/login_screen.dart';

import '../support/memory_key_value_store.dart';

void main() {
  Future<AppState> startState(MockClient client) async {
    final state = AppState(
      repository: InstanceRepository(MemoryKeyValueStore()),
      httpClient: client,
    );
    await state.start();
    return state;
  }

  testWidgets('zeigt Pflichtfeld-Meldungen auf Deutsch, ohne Netzwerkaufruf', (
    tester,
  ) async {
    var requests = 0;
    final state = await startState(
      MockClient((_) async {
        requests++;
        return http.Response('', 500);
      }),
    );
    await tester.pumpWidget(MaterialApp(home: LoginScreen(state: state)));

    await tester.tap(find.text('Anmelden'));
    await tester.pumpAndSettle();

    expect(
      find.text('Bitte die Adresse der Instanz eingeben.'),
      findsOneWidget,
    );
    expect(find.text('Bitte eine E-Mail-Adresse eingeben.'), findsOneWidget);
    expect(find.text('Bitte ein Passwort eingeben.'), findsOneWidget);
    expect(requests, 0);
  });

  testWidgets('prüft die E-Mail-Form und meldet Fehler der Instanz', (
    tester,
  ) async {
    final state = await startState(
      MockClient((request) async {
        final body = jsonDecode(request.body) as Map<String, Object?>;
        expect(body['email'], 'anna@example.org');
        return http.Response(
          jsonEncode({
            'statusCode': 401,
            'message': 'E-Mail oder Passwort falsch.',
          }),
          401,
          headers: {'content-type': 'application/json'},
        );
      }),
    );
    await tester.pumpWidget(MaterialApp(home: LoginScreen(state: state)));

    await tester.enterText(
      find.byKey(const Key('address')),
      'orca.example.com',
    );
    await tester.enterText(find.byKey(const Key('email')), 'anna@');
    await tester.enterText(find.byKey(const Key('password')), 'geheim-geheim');
    await tester.tap(find.text('Anmelden'));
    await tester.pumpAndSettle();
    expect(
      find.text('Bitte eine gültige E-Mail-Adresse eingeben.'),
      findsOneWidget,
    );

    await tester.enterText(find.byKey(const Key('email')), 'anna@example.org');
    await tester.tap(find.text('Anmelden'));
    await tester.pumpAndSettle();
    expect(find.text('E-Mail oder Passwort falsch.'), findsOneWidget);
    expect(state.status, AppStatus.signedOut);
  });

  testWidgets('erkennt einen Einladungslink und zeigt den Hinweis', (
    tester,
  ) async {
    final state = await startState(
      MockClient((_) async => http.Response('', 500)),
    );
    await tester.pumpWidget(MaterialApp(home: LoginScreen(state: state)));
    await tester.enterText(
      find.byKey(const Key('address')),
      'https://orca.example.com/invite/tok123',
    );
    await tester.pumpAndSettle();
    expect(find.textContaining('Einladungslink erkannt'), findsOneWidget);
  });
}
