import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/app.dart';
import 'package:orca_mobile/src/demo/review_access.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/session/instance_catalog.dart';
import 'package:orca_mobile/src/session/language_preference.dart';
import 'package:orca_mobile/src/ui/login_screen.dart';

import '../support/localized_app.dart';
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

  testWidgets('shows required-field messages without a network call', (
    tester,
  ) async {
    var requests = 0;
    final state = await startState(
      MockClient((_) async {
        requests++;
        return http.Response('', 500);
      }),
    );
    await tester.pumpWidget(localizedApp(home: LoginScreen(state: state)));

    await tester.tap(find.text('Sign in'));
    await tester.pumpAndSettle();

    expect(find.text('Please enter the server address.'), findsOneWidget);
    expect(find.text('Please enter an email address.'), findsOneWidget);
    expect(find.text('Please enter a password.'), findsOneWidget);
    expect(requests, 0);
  });

  testWidgets('checks the email format and reports errors from the server', (
    tester,
  ) async {
    final state = await startState(
      MockClient((request) async {
        final body = jsonDecode(request.body) as Map<String, Object?>;
        expect(body['email'], 'anna@example.org');
        return http.Response(
          jsonEncode({
            'statusCode': 401,
            'message': 'Wrong email or password.',
          }),
          401,
          headers: {'content-type': 'application/json'},
        );
      }),
    );
    await tester.pumpWidget(localizedApp(home: LoginScreen(state: state)));

    await tester.enterText(
      find.byKey(const Key('address')),
      'orca.example.com',
    );
    await tester.enterText(find.byKey(const Key('email')), 'anna@');
    await tester.enterText(find.byKey(const Key('password')), 'secret-secret');
    await tester.tap(find.text('Sign in'));
    await tester.pumpAndSettle();
    expect(find.text('Please enter a valid email address.'), findsOneWidget);

    await tester.enterText(find.byKey(const Key('email')), 'anna@example.org');
    await tester.tap(find.text('Sign in'));
    await tester.pumpAndSettle();
    expect(find.text('Wrong email or password.'), findsOneWidget);
    expect(state.status, AppStatus.signedOut);
  });

  testWidgets('recognizes an invite link and shows the notice', (tester) async {
    final state = await startState(
      MockClient((_) async => http.Response('', 500)),
    );
    await tester.pumpWidget(localizedApp(home: LoginScreen(state: state)));
    await tester.enterText(
      find.byKey(const Key('address')),
      'https://orca.example.com/invite/tok123',
    );
    await tester.pumpAndSettle();
    expect(find.textContaining('Invite link detected'), findsOneWidget);
  });

  testWidgets('the language button switches the app language and stores it', (
    tester,
  ) async {
    final store = MemoryKeyValueStore();
    final state = AppState(
      repository: InstanceRepository(store),
      languagePreference: LanguagePreferenceRepository(store),
      httpClient: MockClient((_) async => http.Response('', 500)),
    );
    await state.start();
    await tester.pumpWidget(OrcaApp(state: state));
    await tester.pumpAndSettle();
    // The test device language is English; the form is shown in English.
    expect(find.text('Sign in to hello-orca'), findsOneWidget);

    await tester.tap(find.byKey(const Key('language-button')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('language-de')));
    await tester.pumpAndSettle();

    expect(find.text('Bei hello-orca anmelden'), findsOneWidget);
    expect(store.values[LanguagePreferenceRepository.storageKey], 'de');
    expect(state.locale, const Locale('de'));
  });

  testWidgets(
    'the review login starts the demo mode without any network call',
    (tester) async {
      var requests = 0;
      final state = AppState(
        repository: InstanceRepository(MemoryKeyValueStore()),
        httpClient: MockClient((_) async {
          requests++;
          return http.Response('', 500);
        }),
        reviewAccess: const ReviewAccess(
          email: 'review@example.org',
          password: 'Review-Pass-1',
        ),
      );
      await tester.runAsync(state.start);
      await tester.pumpWidget(OrcaApp(state: state));
      await tester.pump();

      // The server address may stay empty.
      await tester.enterText(
        find.byKey(const Key('email')),
        'Review@Example.org',
      );
      await tester.enterText(
        find.byKey(const Key('password')),
        'Review-Pass-1',
      );
      await tester.runAsync(() async {
        await tester.tap(find.text('Sign in'));
        await Future<void>.delayed(const Duration(milliseconds: 50));
      });
      await tester.pump();

      expect(state.isDemo, isTrue);
      expect(state.status, AppStatus.signedIn);
      expect(
        find.text('Demo mode: sample data, no server connection'),
        findsOneWidget,
      );
      expect(requests, 0);

      await tester.runAsync(() async {
        await tester.tap(find.text('Leave'));
        await Future<void>.delayed(const Duration(milliseconds: 20));
      });
      await tester.pump();
      expect(state.isDemo, isFalse);
      expect(state.status, AppStatus.signedOut);
      expect(find.byType(LoginScreen), findsOneWidget);
      expect(state.instances, isEmpty, reason: 'the demo is never saved');
    },
  );
}
